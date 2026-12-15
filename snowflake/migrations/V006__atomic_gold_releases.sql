-- V006: publish GOLD as one atomic release.
--
-- A complete candidate is built and checked in GOLD_STAGING, then published with
-- ALTER SCHEMA GOLD_STAGING SWAP WITH GOLD, a single metadata operation.  Consumers
-- see the previous release or the new one, never a mix.  After the swap the previous
-- release sits in GOLD_STAGING until the next build starts, so rollback is a second swap.
--
-- A swap requires ownership of both schemas, so they move to the transformation role
-- (the engineering role inherits it).  Grants stay with each schema object through a
-- swap, so read access is granted to the candidate by the publish step after its checks
-- pass, rather than by future grants that would expose unchecked candidates.

GRANT OWNERSHIP ON SCHEMA GOLD TO ROLE BASEBALL_TRANSFORMER COPY CURRENT GRANTS;
GRANT OWNERSHIP ON SCHEMA GOLD_STAGING TO ROLE BASEBALL_TRANSFORMER COPY CURRENT GRANTS;
GRANT OWNERSHIP ON ALL TABLES IN SCHEMA GOLD TO ROLE BASEBALL_TRANSFORMER COPY CURRENT GRANTS;
GRANT OWNERSHIP ON ALL TABLES IN SCHEMA GOLD_STAGING TO ROLE BASEBALL_TRANSFORMER COPY CURRENT GRANTS;

REVOKE SELECT ON FUTURE TABLES IN SCHEMA GOLD FROM ROLE BASEBALL_APP_READER;
REVOKE SELECT ON FUTURE VIEWS IN SCHEMA GOLD FROM ROLE BASEBALL_APP_READER;

-- Readers need USAGE on whichever schema is named GOLD after a swap.
GRANT USAGE ON SCHEMA GOLD_STAGING TO ROLE BASEBALL_APP_READER;
