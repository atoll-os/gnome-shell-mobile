#!/bin/bash
# Fetch the current Fedora Rawhide gnome-shell specfile and adapt it for
# the GNOME Mobile build. Every sed is followed by a check so that specfile
# changes in dist-git fail the build loudly instead of producing packages
# with silently wrong dependencies.
set -euo pipefail

version=$(./.packit/get-version.sh)
test -n "$version"

rm -rf .packit_rpm
git clone https://src.fedoraproject.org/rpms/gnome-shell .packit_rpm --branch rawhide --depth=1
rm -f .packit_rpm/sources
spec=.packit_rpm/gnome-shell.spec

# Downstream patches target the Fedora release tarball, not this tree.
sed -i '/^Patch[0-9]*[[:space:]]*:/d' "$spec"
! grep -q '^Patch' "$spec"

# mutter and gnome-settings-daemon are exact-version dependencies of the
# mobile shell (see meson.build), so pin them in lockstep.
sed -i "s/^%define mutter_version .*/%define mutter_version ${version}/" "$spec"
grep -qxF "%define mutter_version ${version}" "$spec"
sed -i "s/^%define gnome_settings_daemon_version .*/%define gnome_settings_daemon_version ${version}/" "$spec"
grep -qxF "%define gnome_settings_daemon_version ${version}" "$spec"
sed -i 's/^BuildRequires:  mutter-devel >= %{mutter_version}$/BuildRequires:  mutter-devel = %{mutter_version}/' "$spec"
grep -qxF 'BuildRequires:  mutter-devel = %{mutter_version}' "$spec"
sed -i 's/^Requires:       mutter%{?_isa} >= %{mutter_version}$/Requires:       mutter%{?_isa} = %{mutter_version}/' "$spec"
grep -qxF 'Requires:       mutter%{?_isa} = %{mutter_version}' "$spec"
sed -i 's/^Requires:       gnome-settings-daemon%{?_isa} >= %{gnome_settings_daemon_version}$/Requires:       gnome-settings-daemon%{?_isa} = %{gnome_settings_daemon_version}/' "$spec"
grep -qxF 'Requires:       gnome-settings-daemon%{?_isa} = %{gnome_settings_daemon_version}' "$spec"

# The mobile network indicator queries ModemManager through its typelib
# (gi://ModemManager), which the stock spec does not require.
sed -i 's/^Requires:       gnome-settings-daemon%{?_isa} = %{gnome_settings_daemon_version}$/&\nRequires:       ModemManager-glib%{?_isa}/' "$spec"
grep -qxF 'Requires:       ModemManager-glib%{?_isa}' "$spec"

# Fedora builds from release tarballs, which ship the generated stylesheets;
# building from git needs sassc to compile them.
sed -i 's/^BuildRequires:  git-core$/BuildRequires:  git-core\nBuildRequires:  sassc/' "$spec"
grep -qxF 'BuildRequires:  sassc' "$spec"

# The mobile shell ships an additional D-Bus service.
sed -i '\|^%{_datadir}/dbus-1/services/org\.gnome\.Shell\.Screencast\.service$|a %{_datadir}/dbus-1/services/org.gnome.Shell.SensorDaemon.service' "$spec"
grep -qxF '%{_datadir}/dbus-1/services/org.gnome.Shell.SensorDaemon.service' "$spec"

# The mobile session's GSettings overrides are installed next to the stock
# ones (data/10_org.gnome.shell.mobile.gschema.override).
sed -i '\|^%{_datadir}/glib-2.0/schemas/00_org\.gnome\.shell\.gschema\.override$|a %{_datadir}/glib-2.0/schemas/10_org.gnome.shell.mobile.gschema.override' "$spec"
grep -qxF '%{_datadir}/glib-2.0/schemas/10_org.gnome.shell.mobile.gschema.override' "$spec"
