#!/bin/bash
# Print the RPM version derived from the meson project version:
# "51.alpha.mobile.0" (meson/tarball form) becomes "51~alpha.mobile.0" (RPM
# form, so pre-releases sort below the final release, as in Fedora packaging).
set -euo pipefail

sed -n "s/^\s*version: '\([^']*\)',\s*$/\1/p" meson.build | head -n1 |
    sed 's/\.alpha/~alpha/; s/\.beta/~beta/; s/\.rc/~rc/'
