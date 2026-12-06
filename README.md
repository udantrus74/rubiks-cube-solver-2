# Rubik's Cube solver

A deterministic Rubik's Cube solver for the make.fun bounty
"rubiks-cube-solver-01-run-20261206". It reads the scrambled cubes under
/input and writes one solution.txt (a move string in the half-turn metric)
per instance under /output.

Engine: an original implementation of Kociemba's two-phase algorithm —
cubie model, coordinate move tables and pruning tables generated in memory
at startup. Phase-1 solutions are enumerated by increasing length with an
optimal phase-2 per endpoint, a boundary-merge pass, and the same search on
the inverse cube, keeping the shortest total found. All budgets are work
counts, never the clock, so two runs produce byte-identical output.
