/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */
import Gio from 'gi://Gio';

import * as RemoteSearch from 'resource:///org/gnome/shell/ui/remoteSearch.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that a remote search provider can be asked for results
// right after it was loaded, before its D-Bus proxy is initialized, as when
// the providers are reloaded during a search because the installed apps
// changed. Nobody owns the test provider's bus name (tests/data/remote-search),
// and it cannot be activated either.

export var METRICS = {};

const APP_ID = 'org.gnome.Shell.RemoteSearchTest.desktop';

/**
 * run:
 */
export async function run() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.search-providers'});
    const provider = RemoteSearch.loadRemoteSearchProviders(settings)
        .find(p => p.id === APP_ID);
    console.assert(provider, 'Expected the test search provider to be loaded');

    // Ask in the same main loop iteration, before the proxy is initialized,
    // as a search does
    const results = await provider.getInitialResultSet(['test'],
        new Gio.Cancellable());
    console.assert(results.length === 0,
        `Expected no results from the test search provider, got ${results}`);

    await Scripting.waitLeisure();
}
