#!/bin/bash
# Create the source tarball, laid out as <name>-<tarball-version>/ so that
# the specfile's "%autosetup -n %{name}-%{gnome_tarball_version}" works
# unchanged. Meson subprojects (gvc, libshew, ...) are vendored, as in
# upstream release tarballs. Only tracked files and subprojects go in, so
# stray build directories can never leak into the tarball. Only the archive
# path may go to stdout - packit reads it from there.
set -euo pipefail

name=gnome-shell
rpm_version=$(./.packit/get-version.sh)
tarball_version=${rpm_version//\~/.}
dir="${name}-${tarball_version}"

meson subprojects download 1>&2
mkdir -p .packit_rpm
{ git ls-files --recurse-submodules; find subprojects \( -type f -o -type l \) -not -path '*/.git/*'; } |
    sort -u |
    tar --transform "s|^|${dir}/|S" -czf ".packit_rpm/${dir}.tar.gz" --files-from=-
echo ".packit_rpm/${dir}.tar.gz"
