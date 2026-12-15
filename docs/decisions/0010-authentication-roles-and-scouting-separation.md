# 0010. Authentication, roles, and separation of scouting data

## Context
The application began as a demonstration on public data, protected only by network isolation.  A club deployment would hold proprietary information, scouting above all, and would need to know who read what.  Two failure modes matter: an unauthenticated request reading data, and an authenticated user, or a defect in application code, exposing scouting data to someone entitled only to general research.

## Decision
* **Authentication.**  The API verifies OpenID Connect access tokens from the organization's identity provider (for example Microsoft Entra ID): signature against the provider's published keys, issuer, audience, and expiry.  Every route except a bare liveness check requires a valid token.  The web app sits behind the hosting platform's sign-in (for example Azure Container Apps authentication), whose token the web server forwards to the API; the API trusts no header other than a verified token.
* **Roles.**  Token claims (app roles, or group ids through `ROLE_MAP`) map to four application roles: `viewer` (statistics), `scouting` (scouting reports and future-value grades), `ops` (data health and operational endpoints), and `assistant` (the AI assistant).  They are enforced on every REST route, every GraphQL field that carries restricted data, and every assistant tool: a tool the user lacks the role for is never offered to the model.
* **Scouting separation in depth.**  Scouting data is separated in Snowflake as well as in the API.  Clean scouting reports live in a `SCOUTING` schema, and the publish step grants `GOLD.SCOUTING_LATEST` only to `BASEBALL_SCOUTING_READER`, which analysts do not inherit.  The API reads general data through `BASEBALL_APP_READER`, which cannot read scouting at all, and uses a second connection with the scouting role only for users who hold the `scouting` role.
* **Audit.**  Authentication failures, authorization denials, scouting reads, operational reads, and assistant questions are written as structured audit events to standard output, where the hosting platform retains them.  The request log records the user on every request.
* **Local development.**  `AUTH_MODE=none` acts as a local user with all roles.  The API refuses to start that way unless it listens on a loopback address, or the operator states (`ALLOW_UNAUTHENTICATED=local-only`) that its port is published on localhost only, as the Compose file does.  Every published Compose port is bound to `127.0.0.1`.

## Consequences
* A defect in an API route cannot leak scouting data through the general connection, because that connection's Snowflake role has no access to it.
* Granting scouting access in the application is one deliberate step in the identity provider (assigning the `scouting` app role); the API's service user holds both Snowflake roles and chooses the connection per request.  Direct Snowflake access for scouting staff is a separate grant of `BASEBALL_SCOUTING_READER`.
* The API depends on the identity provider's key endpoint; keys are cached by the verifier, so an outage affects new keys only.
* The web app does not implement its own sign-in flow; it relies on the hosting platform's.  A deployment without such a proxy needs one (for example oauth2-proxy) in front of the web container.
