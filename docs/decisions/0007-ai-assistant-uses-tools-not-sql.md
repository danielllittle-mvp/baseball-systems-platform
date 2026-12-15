# 0007. The AI assistant calls validated tools and never writes SQL

## Context
Front office users want to ask questions in plain language.  Letting a language model generate SQL against the warehouse risks wrong answers that look right, expensive queries, and access to data the user should not see.

## Decision
The assistant uses Claude tool use with a fixed set of tools that wrap the API's existing repository functions.  Every tool input is validated with zod, every tool is read-only, tool use is capped at six rounds per question, requests are rate-limited, and the API key stays on the server.  Each answer lists the lookups behind it.  The system prompt states that scouting data is synthetic.

## Consequences
* The assistant can only answer what the tools can answer; new questions need new tools, which go through review and tests.
* Numbers in answers come from the same queries as the rest of the application.
* Without an API key, the feature is off and the rest of the application is unaffected.
