# 0008. Plain SQL and Python for transformations

## Context
A transformation framework adds dependency management, documentation, and testing conventions.  It also adds a tool for every engineer and analyst to learn, and it hides the control flow that this platform depends on: reconciliation before the build, checks before publish, and clone-based promotion.

## Decision
Transformations are ordered SQL files run by a small Python module that renders the target schema, logs each step to `OPS`, and controls the gates explicitly.  Tests run the same files.

## Consequences
* Anyone who reads SQL can follow and change a transformation.
* Ordering is by file name rather than an inferred dependency graph; this is manageable at the current size and should be revisited if the number of models grows substantially.
