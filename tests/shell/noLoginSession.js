/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the shell copes with running outside a login
// session, when logind has no session for it either.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    // The shell only creates the screen shield when GDM can lock the screen,
    // and the screen shield looks up the login session when it is created
    const screenShield = Main.screenShield ?? new ScreenShield.ScreenShield();

    const loginManager = LoginManager.getLoginManager();
    const session = await loginManager.getCurrentSessionProxy();
    console.assert(session === null, 'Expected no login session');
    console.assert(!screenShield.locked, 'Expected an unlocked screen shield');

    await Scripting.waitLeisure();
}
