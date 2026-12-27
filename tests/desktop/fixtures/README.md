# Desktop updater fixtures

Tests use small synthetic TAR, native-image, PE, and application-directory fixtures created at runtime. They do not contain Discord binaries, account data, signing keys, or cached packages.

The updater tests use local temporary directories and an in-process HTTP server. No test requires access to the live Discord service. Live manifest checks and full-package downloads remain opt-in release tests because of their size.
