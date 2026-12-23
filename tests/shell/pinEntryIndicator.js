import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as AuthPrompt from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// The dots of the PIN entry are destroyed when the PIN was right, which can be
// at any moment of their loading animation. A handler that is disconnected
// after its dot is gone is a critical warning, which ends the test.

const N_DIGITS = 4;

function createIndicator() {
    const indicator = new AuthPrompt.PinEntryIndicator(N_DIGITS);
    Main.uiGroup.add_child(indicator);
    indicator.setActiveDigits(N_DIGITS);
    indicator.setIsLoading(true);
    return indicator;
}

/**
 * run:
 */
export async function run() {
    Main.overview.hide();
    await Scripting.waitLeisure();

    if (!St.Settings.get().enable_animations)
        throw new Error('Nothing to test without animations');

    // Without an interruption, every dot goes up and comes back down
    const indicator = createIndicator();
    const highest = new Array(N_DIGITS).fill(0);
    const timeline = new Clutter.Timeline({actor: indicator, duration: 1100});
    timeline.connect('new-frame', () => {
        indicator.get_children().forEach((digit, i) => {
            highest[i] = Math.min(highest[i], digit.translation_y);
        });
    });
    timeline.start();
    await Scripting.sleep(1100);
    timeline.stop();

    if (highest.some(y => y > -5))
        throw new Error(`The dots only moved by ${highest}`);
    if (indicator.get_children().some(digit => digit.translation_y !== 0))
        throw new Error('The dots did not come back');
    indicator.destroy();

    // On the way up, with some still waiting; up and down; on the way down
    for (const delay of [240, 340, 440, 560, 700]) {
        const interrupted = createIndicator();
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(delay);
        interrupted.destroy();
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(500);
    }
}
