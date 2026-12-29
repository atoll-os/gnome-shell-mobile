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
// goes back to the clock first or the notification goes away; that an action
// waits for the unlock too, unless its notification lets it run while locked,
// as those of a ringing alarm; that a notification lights the screen, also one
// of an app that has another from before the lock; and that the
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

    // An action waits like the notification, unless the notification says that
    // it may run on the lock screen
    for (const whenLocked of [false, true]) {
        // eslint-disable-next-line no-await-in-loop
        await lock(screenShield);
        const source = new MessageTray.Source({title: 'Test'});
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source, title: 'Test'});
        let runs = 0;
        const stop = notification.addAction('Stop', () => runs++);
        notification.addAction('Other', () => {});
        notification.canActivateWhenLocked = action => whenLocked && action === stop;
        source.addNotification(notification);

        message = new MessageList.NotificationMessage(notification);
        message.updateForLockScreen();
        console.assert(message.expanded === whenLocked,
            'Expected only buttons that work on the lock screen to be in sight');
        message._actions.get(stop).emit('clicked', 1);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.waitLeisure();
        console.assert(runs === (whenLocked ? 1 : 0),
            `Expected the action to ${whenLocked ? 'run at once' : 'wait'}`);
        console.assert(screenShield.locked, 'Expected the screen to stay locked');
        const {_activePage: page, _promptBox: prompt} = screenShield._dialog;
        console.assert((page === prompt) === !whenLocked,
            'Expected only an action that waits to ask for the PIN');
        // eslint-disable-next-line no-await-in-loop
        await unlock(screenShield);
        console.assert(runs === 1, 'Expected the action to have run once');
        message.destroy();
    }

    // A notification lights the screen, whether its app has another one from
    // before the lock or not
    const early = new MessageTray.Source({title: 'Early'});
    Main.messageTray.add(early);
    early.addNotification(new MessageTray.Notification({source: early, title: 'Before'}));
    await lock(screenShield);
    const late = new MessageTray.Source({title: 'Late'});
    Main.messageTray.add(late);
    let lit = 0;
    const litId = screenShield.connect('wake-up-screen', () => lit++);
    for (const source of [early, late]) {
        lit = 0;
        source.addNotification(new MessageTray.Notification({source, title: 'Now'}));
        console.assert(lit === 1, `${source.title}: expected the screen to be lit once, not ${lit} times`);
    }
    screenShield.disconnect(litId);
    await unlock(screenShield);
    [early, late].forEach(source => source.destroy());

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
