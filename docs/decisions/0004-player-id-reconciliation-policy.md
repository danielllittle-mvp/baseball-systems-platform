# 0004. One-to-one identifier matching; never publish uncertain ids

## Context
Every data provider identifies players differently.  A wrong link silently merges two players' data in every downstream model, which is worse than a missing link.

## Decision
Link legacy players to the vendor register by Baseball-Reference id, then Retrosheet id, and accept a match only when it is one-to-one in both directions.  Classify every record.  `CONFLICT` (the two ids point to different vendor records) and `AMBIGUOUS` (several legacy records claim one vendor record) never publish vendor ids, and appear in `PLAYER_ID_EXCEPTIONS` for data stewards.  A blocking check enforces this.

## Consequences
* Downstream joins on MLBAM or FanGraphs ids are safe.
* A small number of players lack vendor ids until a steward resolves them; a warning check alerts if the exception count grows.
* Applied to the real data, the policy surfaces actual source defects rather than hiding them.
