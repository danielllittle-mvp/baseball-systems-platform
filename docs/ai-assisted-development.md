# AI-assisted development

This project was built with an AI coding agent as a core part of the workflow.  The practice it follows is the one used for any code that ships: the engineer owns correctness, quality, and security, and nothing is accepted on the basis that a model produced it.

## How generated code was verified

| Risk | Guardrail in this repository |
|---|---|
| SQL that parses but computes the wrong number | Every silver and gold SQL file runs on Snowflake against real fixture data with assertions on known results; production parity checks compare legacy reports with gold on every run |
| Plausible but wrong domain logic | Tests assert known facts from public data (rate-stat definitions, stint totals, identifier matches for specific players) |
| Silent data problems | Nineteen data quality checks run before publishing; on the real data they found genuine source defects, which are documented rather than suppressed |
| Injection and unsafe input | zod validation on every request, bound parameters, allow-listed sort columns, and tests that send SQL metacharacters |
| Drift between generated artifacts and their source | A test fails if the committed bronze migration differs from the catalog that generates it |
| Unreviewed changes | CI runs lint, type checks, and all suites on every pull request; the pull request template asks for confirmation that AI-generated code was reviewed and covered by tests |

## When to trust the output and when to dig in

* **Trusted after tests pass:** boilerplate (types, routes, DDL generated from the catalog), standard library usage, and UI layout.
* **Always read line by line:** SQL aggregation and window logic, anything involving identifiers or money-like totals, security controls (roles, grants, validation), and concurrency or retry behavior.
* **Verified against an independent source:** baseball calculations, by recomputing them outside the SQL.

## AI in the product

The "Ask the data" assistant applies the same principle to end users: the model can only call validated, read-only tools, and each answer lists the lookups behind it so a user can check the source of every number.
