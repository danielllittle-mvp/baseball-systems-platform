# 0006. GraphQL alongside REST over one repository

## Context
The front end needs simple, cacheable endpoints.  Analysts and other internal applications want to request nested data (a team season with its roster and each player's career) in one call.

## Decision
Expose both.  REST and GraphQL resolvers call the same repository functions, so they share validation, SQL, and caching.  Nested player lookups in GraphQL go through a per-request DataLoader so a roster costs one query, not one per player.

## Consequences
* One place to change each query; both interfaces always return the same numbers.
* GraphQL query depth is limited by the schema's shape (no recursive types), which bounds cost.
