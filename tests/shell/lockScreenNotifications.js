/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */
import * as GnomeSession from 'resource:///org/gnome/shell/misc/gnomeSession.js';
import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageList from 'resource:///org/gnome/shell/ui/messageList.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that a notification tapped on the locked lock screen
// opens only once the screen is unlocked, and not at all when the lock screen
// goes back to the clock first or the notification goes away; and that the
// screen locks when the session goes idle while the lock screen is up but the
// screen not locked.

export var METRICS = {};

let activations = 0;

/**
 * @returns {MessageList.NotificationMessage} a message of a new notification
 */
function tapNotification() {
    const source = new MessageTray.Source({
        title: 'Test',
        iconName: 'dialog-information-symbolic',
    });
    Main.messageTray.add(source);
    const notification = new MessageTray.Notification({
        source,
        title: 'Test',
        body: 'Tap me',
    });
    notification.connect('activated', () => activations++);
    source.addNotification(notification);

    const message = new MessageList.NotificationMessage(notification);
    message.emit('clicked', 1);
    return message;
}

/**
 * @param {ScreenShield.ScreenShield} screenShield - the screen shield
 */
async function lock(screenShield) {
    activations = 0;
    screenShield.lock(false);
    await Scripting.waitLeisure();
    console.assert(screenShield.locked, 'Expected the screen to be locked');
}

/**
 * @param {ScreenShield.ScreenShield} screenShield - the screen shield
 */
async function unlock(screenShield) {
    // Stands in for the user entering the PIN
    screenShield.deactivate(false);
    await Scripting.waitLeisure();
    console.assert(!screenShield.locked && !screenShield.active,
        'Expected the screen to be unlocked');
}

/**
 * run:
 */
export async function run() {
    // The phone's unlock dialog starts verifying the user when the screen
    // locks, over a reauthentication channel to GDM that the mocked GDM of the
    // test runner can't open: leave the verification pending instead
    UserVerifier.ShellUserVerifier.prototype._getUserVerifierProxies =
        () => new Promise(() => {});

    // The shell only creates the screen shield when GDM can lock the screen
    const screenShield = Main.screenShield ?? new ScreenShield.ScreenShield();

    // A tapped notification asks for the PIN and opens after unlocking
    await lock(screenShield);
    let message = tapNotification();
    await Scripting.waitLeisure();
    console.assert(activations === 0,
        'Expected the notification to stay closed while the screen is locked');
    console.assert(screenShield._dialog._activePage === screenShield._dialog._promptBox,
        'Expected the tap to ask for the PIN');
    await unlock(screenShield);
    console.assert(activations === 1,
        'Expected the notification to open once the screen is unlocked');
    message.destroy();

    // Going back to the clock drops the tap
    await lock(screenShield);
    message = tapNotification();
    screenShield._dialog.cancel();
    await Scripting.waitLeisure();
    await unlock(screenShield);
    console.assert(activations === 0,
        'Expected the notification to stay closed after going back to the clock');
    message.destroy();

    // A notification that goes away before the unlock isn't opened
    await lock(screenShield);
    message = tapNotification();
    message.notification.destroy();
    await Scripting.waitLeisure();
    await unlock(screenShield);
    console.assert(activations === 0,
        'Expected a notification that went away to stay closed');
    message.destroy();

    // The session going idle while the lock screen is up, but the screen not
    // locked (the screen saver only), arms the lock
    screenShield.activate(false);
    await Scripting.waitLeisure();
    console.assert(screenShield.active && !screenShield.locked,
        'Expected the lock screen to be up and the screen not locked');
    screenShield._onStatusChanged(GnomeSession.PresenceStatus.IDLE);
    console.assert(screenShield._lockTimeoutId !== 0,
        'Expected the session going idle to arm the lock');
    await unlock(screenShield);
}
